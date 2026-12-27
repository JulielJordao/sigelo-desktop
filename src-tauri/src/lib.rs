// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
mod commands;
mod dependency_manager;
mod directory;
mod monitors;
mod notice;
mod offline;
mod pdf;
mod presenter;
mod projection;
mod state;
mod stream;
mod timer;
mod transmission;
mod remote;
mod youtube;
mod bible;
mod google_auth;
mod stock;

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

use crate::state::app_state::AppState;
use crate::stream::PipelineState;
use obfstr::obfstr;
use std::net::{SocketAddr, TcpStream};
use std::sync::Arc;
use std::time::Duration;
use tauri::command;
use tokio::sync::Mutex;

use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};

#[tauri::command]
fn load_premium_module() -> Result<String, String> {
    // 1. O arquivo criptografado é embutido no executável
    let file_data = include_bytes!("premium-bundle.dat");

    if file_data.len() < 28 {
        return Err("Módulo corrompido.".into());
    }

    // 2. Separa o IV (12 bytes) do restante (Dados + Auth Tag)
    let (iv, data_and_tag) = file_data.split_at(12);
    let nonce = Nonce::from_slice(iv);

    // 3. Inicia o decodificador lendo a chave ofuscada DIRETAMENTE na chamada.
    // Assim o Rust entende que a variável temporária só precisa viver nesta linha!
    let cipher = Aes256Gcm::new_from_slice(obfstr!(env!("SIGELO_UPDATER_KEY")).as_bytes())
        .map_err(|_| "Falha ao iniciar cifra")?;

    // 4. Descriptografa. Se a chave estiver errada ou o arquivo alterado, isso falha.
    let decrypted_bytes = cipher
        .decrypt(nonce, data_and_tag)
        .map_err(|_| "Licença inválida ou arquivo corrompido")?;

    // 5. Retorna o JavaScript puro em formato de String para o Vue
    String::from_utf8(decrypted_bytes).map_err(|_| "Erro de codificação UTF-8".into())
}

// Comando que o frontend vai chamar
#[tauri::command]
fn is_online() -> bool {
    // Tenta conectar no DNS do Google (8.8.8.8) na porta 53 (porta de DNS)
    let addr = SocketAddr::from(([8, 8, 8, 8], 53));

    // Define um timeout de 2 segundos. Se não responder, assume offline.
    match TcpStream::connect_timeout(&addr, Duration::from_secs(2)) {
        Ok(_) => true,
        Err(_) => false,
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 1. Desativa recursos de taxa de atualização variável que causam flickering em 75Hz+
    // 2. Desativa o 'Occlusion Tracker' que às vezes faz o Windows 'pausar' o app sem bordas
    std::env::set_var(
        "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
        "--disable-features=msWebview2EnableVariableRefreshRate,CalculateNativeWinOcclusion",
    );

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_fs::init())
        .manage(AppState::new())
        .manage(crate::stream::PipelineState::new())
        .manage(Arc::new(Mutex::new(
            None::<crate::transmission::transmission::ServerHandle>,
        )))
        // Controle remoto pelo celular (rede local)
        .manage(Arc::new(Mutex::new(
            None::<crate::remote::remote::RemoteServerHandle>,
        )))
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_shell::init())
        // 1. REGISTRAMOS OS COMANDOS AQUI:
        .invoke_handler(tauri::generate_handler![
            load_premium_module,
            greet, // Seu comando de teste original
            crate::monitors::display::get_monitors,
            crate::monitors::detector::detect_projector_cmd,
            crate::commands::projection::update_projection,
            crate::commands::projection::stop_projection,
            crate::commands::projection::get_current_projection,
            crate::commands::projection::prepare_projection_window,
            crate::commands::projection::toggle_projection_visibility,
            crate::commands::projection::close_stage_window,
            crate::projection::guard::bring_projection_to_front,
            crate::projection::guard::retake_projection_if_covered,
            crate::projection::guard::set_projection_guard,
            crate::projection::guard::set_projection_keep_on_top,
            crate::commands::openlyrics::pick_openlyrics_files,
            crate::commands::itunes::search_itunes,
            crate::commands::lyrics::fetch_lyrics,
            crate::directory::directory::get_dir_size,
            crate::directory::directory::open_folder_native,
            crate::directory::directory::clear_directory,
            crate::directory::cache_cleaner::get_cache_breakdown,
            crate::directory::cache_cleaner::clear_cache_categories,
            crate::youtube::youtube::update_binaries,
            crate::youtube::youtube::get_youtube_info,
            crate::youtube::youtube::cache_youtube_video,
            crate::youtube::youtube::check_ytdlp_status,
            crate::youtube::youtube::get_cached_videos,
            crate::youtube::youtube::delete_cached_video,
            crate::youtube::youtube::open_youtube_cache_folder,
            crate::pdf::generate_pdf::generate_pdf,
            crate::offline::lyrics::get_offline_lyrics_safe,
            crate::notice::notice::save_notice_settings,
            crate::notice::notice::load_notice_settings,
            crate::notice::notice::sync_notice_playback,
            crate::timer::timer::save_timer_settings,
            crate::timer::timer::load_timer_settings,
            crate::timer::timer::sync_timer_playback,
            stream::play_video,
            stream::stop_video,
            stream::send_video_command,
            stream::get_video_preview,
            stream::get_video_info,
            stream::extract_audio_local,
            stream::ensure_audio_extracted,
            crate::transmission::transmission::start_broadcast_server,
            crate::transmission::transmission::stop_broadcast_server,
            crate::transmission::transmission::update_broadcast_config,
            crate::transmission::transmission::get_broadcast_info,
            crate::remote::remote::start_remote_server,
            crate::remote::remote::stop_remote_server,
            crate::remote::remote::get_remote_info,
            crate::remote::remote::regenerate_remote_pairing,
            crate::remote::remote::publish_remote_message,
            crate::remote::remote::take_remote_pdf,
            crate::bible::bible::scrape_bible_passage,
            crate::google_auth::google_auth::google_login,
            crate::stock::stock::download_stock_background,
            crate::presenter::switch::presenter_offer,
            crate::presenter::switch::presenter_switch,
            is_online,
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let label = window.label();

                // 1. A PROJEÇÃO: Sempre se esconde em qualquer sistema (para reabrir rápido)
                if label == "projection" {
                    api.prevent_close();
                    let _ = window.hide();
                }

                if label == "stage" {
                    api.prevent_close();
                    let _ = window.hide();
                }

                // 2. A JANELA PRINCIPAL: Comportamento diferente por sistema
                if label == "main" {
                    #[cfg(target_os = "macos")]
                    {
                        // No Mac: Impede de fechar e apenas esconde (comportamento de Dock)
                        api.prevent_close();
                        let _ = window.hide();
                    }

                    #[cfg(not(target_os = "macos"))]
                    {
                        // No Windows/Linux: Não fazemos nada!
                        // Deixamos o Tauri seguir o padrão natural, que é fechar a
                        // janela e, por consequência, encerrar o aplicativo de vez.
                    }
                }
            }
        })
        .setup(|app| {
            use tauri::Manager;

            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                if let Err(e) = dependency_manager::ensure_binaries(&handle).await {
                    eprintln!("[ffmpeg_install] {}", e);
                }
            });

            // --- LÓGICA EXCLUSIVA PARA MACOS ---
            #[cfg(target_os = "macos")]
            {
                use tauri::TitleBarStyle;
                if let Some(window) = app.get_webview_window("main") {
                    // Garante que o título esteja vazio para não ocupar espaço
                    let _ = window.set_title("");
                    // Força o Overlay caso o JSON não tenha pego
                    let _ = window.set_title_bar_style(TitleBarStyle::Overlay);
                }
            }

            // --- LÓGICA PARA WINDOWS E LINUX ---
            // Se NÃO for macOS, nós removemos as decorações completamente
            #[cfg(not(target_os = "macos"))]
            {
                if let Some(window) = app.get_webview_window("main") {
                    window.set_decorations(false).unwrap();
                }
            }
            crate::monitors::watch::start_monitor_watcher(app.handle().clone());
            // Avisa quando outro programa cobre a tela de projeção
            crate::projection::guard::start_projection_guard(app.handle().clone());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error running tauri app")
        .run(|app_handle, event| match event {
            // Este evento é acionado quando o usuário clica no ícone do Dock no Mac
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => {
                use tauri::Manager;
                if let Some(window) = app_handle.get_webview_window("main") {
                    let _ = window.show(); // Traz a janela de volta da invisibilidade
                    let _ = window.set_focus(); // Coloca ela em primeiro plano
                }
            }
            _ => {} // Ignora outros eventos do ciclo de vida
        });
}
