//! Troca para o Sigelo Presenter, o programa que substitui este.
//!
//! Aqui só se baixa, confere, instala e abre o novo. Trazer as mídias e desinstalar este app fica com o Presenter,
//! que faz isso depois de abrir e de perguntar à pessoa: se algo falhar antes, este continua funcionando.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use futures_util::StreamExt;
use ring::signature::{UnparsedPublicKey, ED25519};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{ipc::Channel, AppHandle, Manager};
use tokio::io::AsyncWriteExt;

const UPDATER: &str = "https://github.com/JulielJordao/sigelo-gpui-releases/releases/latest/download/updater.json";
/// A mesma chave do `release/update-key.pub` do Presenter.
const PUBLIC_KEY: &str = include_str!("update-key.pub");
/// A primeira versão que sabe receber quem vem daqui.
const FIRST: [u32; 3] = [0, 10, 1];
/// O recado para o Presenter, na pasta de dados deste app.
const NOTE: &str = "troca.json";
const NAME: &str = "Sigelo Presenter";

#[derive(Deserialize)]
struct Signed {
    manifest: String,
    signature: String,
}

#[derive(Deserialize)]
struct Manifest {
    version: String,
    files: BTreeMap<String, Package>,
}

#[derive(Clone, Deserialize)]
struct Package {
    url: String,
    size: u64,
    sha256: String,
}

#[derive(Serialize)]
pub struct Offer {
    version: String,
    /// Em bytes.
    size: u64,
    /// Já está neste computador: é só abrir.
    installed: bool,
}

#[derive(Clone, Serialize)]
#[serde(tag = "step", rename_all = "camelCase")]
pub enum Progress {
    Downloading { received: u64, total: u64 },
    Installing,
    Opening,
}

/// O Presenter que este computador pode receber. `None` = ainda não há versão pronta para a troca.
#[tauri::command]
pub async fn presenter_offer() -> Result<Option<Offer>, String> {
    let manifest = fetch().await?;
    let Some(package) = manifest.files.get(platform()).filter(|_| is_ready(&manifest.version)) else {
        return Ok(None);
    };
    Ok(Some(Offer { size: package.size, installed: installed().is_some(), version: manifest.version }))
}

/// Instala (se preciso), deixa o recado, abre o Presenter e fecha este app. `shortcuts`: os atalhos trocados.
#[tauri::command]
pub async fn presenter_switch(
    app: AppHandle,
    shortcuts: serde_json::Value,
    on_progress: Channel<Progress>,
) -> Result<(), String> {
    let program = match installed() {
        Some(program) => program,
        None => {
            let manifest = fetch().await?;
            let package = manifest.files.get(platform()).filter(|_| is_ready(&manifest.version));
            let package = package.ok_or("O Sigelo Presenter ainda não está disponível para este sistema.")?.clone();
            let work = std::env::temp_dir().join(format!("sigelo-presenter-{}", std::process::id()));
            let result = async {
                std::fs::create_dir_all(&work).map_err(|e| format!("Não foi possível criar a pasta: {e}"))?;
                let file = download(&package, &work, &on_progress).await?;
                let _ = on_progress.send(Progress::Installing);
                tauri::async_runtime::spawn_blocking(move || install(&file)).await.map_err(|e| e.to_string())?
            }
            .await;
            let _ = std::fs::remove_dir_all(&work);
            result?
        }
    };
    let _ = on_progress.send(Progress::Opening);
    leave_note(&app, &shortcuts)?;
    open(&program)?;
    // Tempo de o novo aparecer: a tela não fica vazia entre um e outro.
    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
    app.exit(0);
    Ok(())
}

fn platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(windows) {
        "windows-x64"
    } else {
        "linux-x64"
    }
}

fn is_ready(version: &str) -> bool {
    let parts: Option<Vec<u32>> = version.trim().split('.').map(|part| part.parse().ok()).collect();
    parts.is_some_and(|parts| parts.as_slice() >= FIRST.as_slice())
}

async fn fetch() -> Result<Manifest, String> {
    let offline = |_| "Sem conexão para procurar o Sigelo Presenter.".to_string();
    let response = client()?.get(UPDATER).send().await.map_err(offline)?;
    let response = response.error_for_status().map_err(|_| "O Sigelo Presenter não foi encontrado.".to_string())?;
    read_manifest(&response.text().await.map_err(offline)?)
}

fn client() -> Result<reqwest::Client, String> {
    let timeout = std::time::Duration::from_secs(20);
    // Sem prazo para o download inteiro: em internet lenta ele leva minutos.
    let client = reqwest::Client::builder().user_agent("Sigelo (https://sigelo.cloud)").connect_timeout(timeout);
    client.read_timeout(timeout * 3).build().map_err(|e| e.to_string())
}

/// A assinatura vale para o texto exato do manifesto.
fn read_manifest(text: &str) -> Result<Manifest, String> {
    let signed: Signed = serde_json::from_str(text).map_err(|_| "O aviso de versão veio incompleto.")?;
    let decode = |text: &str| STANDARD.decode(text.trim()).map_err(|_| "A assinatura está em um formato inválido.");
    UnparsedPublicKey::new(&ED25519, decode(PUBLIC_KEY)?)
        .verify(signed.manifest.as_bytes(), &decode(&signed.signature)?)
        .map_err(|_| "A assinatura do Sigelo Presenter não confere, e ele foi recusado.")?;
    serde_json::from_str(&signed.manifest).map_err(|_| "O aviso de versão não pôde ser lido.".into())
}

/// O arquivo só serve se for exatamente o que a assinatura descreve.
async fn download(package: &Package, work: &Path, on_progress: &Channel<Progress>) -> Result<PathBuf, String> {
    let failed = |_| "O download não terminou. Verifique a internet e tente de novo.".to_string();
    let name = package.url.rsplit('/').next().filter(|name| !name.is_empty()).unwrap_or("sigelo-presenter");
    let target = work.join(name);
    let response = client()?.get(&package.url).send().await.map_err(failed)?;
    let mut stream = response.error_for_status().map_err(failed)?.bytes_stream();
    let mut file = tokio::fs::File::create(&target).await.map_err(|e| format!("Não foi possível gravar: {e}"))?;
    let (mut hash, mut received, mut shown) = (Sha256::new(), 0_u64, 0_u64);
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(failed)?;
        file.write_all(&chunk).await.map_err(|e| format!("Não foi possível gravar: {e}"))?;
        hash.update(&chunk);
        received += chunk.len() as u64;
        // Um aviso a cada 256 KB basta para a barra andar.
        if received - shown > 256 * 1024 || received >= package.size {
            shown = received;
            let _ = on_progress.send(Progress::Downloading { received, total: package.size });
        }
    }
    file.flush().await.map_err(|e| format!("Não foi possível gravar: {e}"))?;
    if hex::encode(hash.finalize()) != package.sha256 {
        return Err("O arquivo baixado não confere e foi descartado. Tente de novo.".into());
    }
    Ok(target)
}

/// Onde o Presenter está, se já for uma versão que recebe a troca. Ele grava a versão dele a cada abertura.
fn installed() -> Option<PathBuf> {
    let version = data_dir()?.join("SigeloPresenter").join("versao");
    let version = std::fs::read_to_string(version).ok().filter(|version| is_ready(version));
    version.and_then(|_| places().into_iter().find(|place| place.exists()))
}

/// Os caminhos usados abaixo por `install`.
fn places() -> Vec<PathBuf> {
    if cfg!(windows) {
        return data_dir().map(|dir| dir.join("Programs").join(NAME).join("sigelo.exe")).into_iter().collect();
    }
    let name = if cfg!(target_os = "macos") { format!("{NAME}.app") } else { "Sigelo-Presenter.AppImage".into() };
    let beside = this_app().and_then(|app| app.parent().map(Path::to_path_buf));
    let home = home().map(|home| home.join("Applications"));
    let system = cfg!(target_os = "macos").then(|| PathBuf::from("/Applications"));
    let mut places: Vec<PathBuf> = Vec::new();
    for folder in [beside, system, home].into_iter().flatten() {
        // Aberto direto do .dmg, ou da cópia temporária que o macOS faz de um app recém-baixado.
        let text = folder.to_string_lossy();
        let is_temporary = text.starts_with("/Volumes/") || text.contains("/AppTranslocation/");
        let place = folder.join(&name);
        if !is_temporary && !places.contains(&place) {
            places.push(place);
        }
    }
    places
}

fn home() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}

/// A pasta de dados locais do sistema, a mesma que o Presenter usa.
fn data_dir() -> Option<PathBuf> {
    if cfg!(windows) {
        return std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    }
    if cfg!(target_os = "macos") {
        return home().map(|home| home.join("Library").join("Application Support"));
    }
    let custom = std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).filter(|dir| dir.is_absolute());
    custom.or_else(|| home().map(|home| home.join(".local").join("share")))
}

/// Este app, do jeito que ele sai do computador: o pacote `.app`, o AppImage ou o executável.
fn this_app() -> Option<PathBuf> {
    let program = std::env::current_exe().ok()?;
    if cfg!(target_os = "macos") {
        let bundle = program.ancestors().find(|path| path.extension().is_some_and(|ext| ext == "app"));
        return Some(bundle.unwrap_or(&program).to_path_buf());
    }
    if cfg!(target_os = "linux") {
        if let Some(image) = std::env::var_os("APPIMAGE").map(PathBuf::from).filter(|path| path.is_file()) {
            return Some(image);
        }
    }
    Some(program)
}

fn install(file: &Path) -> Result<PathBuf, String> {
    if cfg!(windows) {
        return install_windows(file);
    }
    // Ao lado deste app; sem permissão ali, na pasta da pessoa.
    let mut reason = "Não há uma pasta para instalar.".to_string();
    for place in places() {
        match put(file, &place) {
            Ok(()) => {
                if cfg!(target_os = "linux") {
                    add_to_menu(&place);
                }
                return Ok(place);
            }
            Err(error) => reason = error,
        }
    }
    Err(format!("O Sigelo Presenter não pôde ser instalado. {reason}"))
}

/// No Linux, um AppImage não aparece sozinho no menu de programas. Sem isto a pessoa não acharia o novo.
fn add_to_menu(program: &Path) {
    let Some(data) = data_dir() else { return };
    let (icon, menu) = (data.join("SigeloPresenter").join("icone.png"), data.join("applications"));
    let entry = format!(
        "[Desktop Entry]\nType=Application\nName={NAME}\nComment=Projeção para igrejas\nExec=\"{}\"\nIcon={}\nCategories=AudioVideo;\nTerminal=false\n",
        program.display(),
        icon.display()
    );
    let write = |file: &Path, content: &[u8]| {
        file.parent().map_or(Ok(()), std::fs::create_dir_all).and_then(|_| std::fs::write(file, content))
    };
    // Falhar aqui não atrapalha a troca: o programa está instalado.
    let icon = write(&icon, include_bytes!("icon.png"));
    if let Err(error) = icon.and_then(|_| write(&menu.join("sigelo-presenter.desktop"), entry.as_bytes())) {
        eprintln!("[presenter] atalho do menu: {error}");
    }
}

/// O instalador responde quando termina. `/S`: sem telas.
fn install_windows(file: &Path) -> Result<PathBuf, String> {
    let status = quiet(file).arg("/S").status().map_err(|e| format!("O instalador não abriu: {e}"))?;
    let program = places().into_iter().find(|place| place.is_file());
    program.filter(|_| status.success()).ok_or_else(|| {
        "O Sigelo Presenter não foi instalado. Se ele estiver aberto, feche-o e tente de novo.".to_string()
    })
}

/// Põe o pacote em `place`. O que havia ali só sai quando o novo está pronto.
fn put(file: &Path, place: &Path) -> Result<(), String> {
    let folder = place.parent().ok_or("A pasta não existe.")?;
    std::fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    let work = folder.join(format!(".sigelo-troca-{}", std::process::id()));
    std::fs::create_dir(&work).map_err(|e| e.to_string())?;
    let result = (|| {
        let new = if cfg!(target_os = "macos") {
            // O `tar` do sistema mantém os links e as permissões, sem os quais a assinatura do app não vale.
            let opened = Command::new("/usr/bin/tar").arg("-xzf").arg(file).arg("-C").arg(&work).status();
            opened.ok().filter(|status| status.success()).ok_or("O pacote baixado não abriu.")?;
            work.join(format!("{NAME}.app"))
        } else {
            let new = work.join("novo");
            std::fs::copy(file, &new).map_err(|e| e.to_string())?;
            make_executable(&new)?;
            new
        };
        if !new.exists() {
            return Err("O pacote baixado não tem o programa.".to_string());
        }
        let old = work.join("anterior");
        if place.exists() {
            std::fs::rename(place, &old).map_err(|e| e.to_string())?;
        }
        std::fs::rename(&new, place).map_err(|e| {
            let _ = std::fs::rename(&old, place);
            e.to_string()
        })
    })();
    let _ = std::fs::remove_dir_all(&work);
    result
}

fn make_executable(_path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(_path, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// O que o Presenter precisa saber: onde está este app e os atalhos, que só o navegador dele conhece.
fn leave_note(app: &AppHandle, shortcuts: &serde_json::Value) -> Result<(), String> {
    let folder = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let note = serde_json::json!({
        "app": this_app(),
        "version": app.package_info().version.to_string(),
        "shortcuts": shortcuts,
    });
    std::fs::write(folder.join(NOTE), note.to_string()).map_err(|e| format!("O recado não foi gravado: {e}"))
}

fn open(program: &Path) -> Result<(), String> {
    let mut command = if cfg!(target_os = "macos") {
        let mut command = Command::new("/usr/bin/open");
        command.arg(program);
        command
    } else {
        quiet(program)
    };
    // Um AppImage deixa no ambiente as bibliotecas dele, que não servem para outro programa.
    for name in [
        "APPDIR", "APPIMAGE", "ARGV0", "OWD", "LD_LIBRARY_PATH", "LD_PRELOAD", "GDK_BACKEND", "GDK_PIXBUF_MODULE_FILE",
        "GIO_EXTRA_MODULES", "GIO_MODULE_DIR", "GSETTINGS_SCHEMA_DIR", "GTK_DATA_PREFIX", "GTK_EXE_PREFIX",
        "GTK_IM_MODULE_FILE", "GTK_PATH", "GTK_THEME", "GST_PLUGIN_SYSTEM_PATH", "GST_PLUGIN_SYSTEM_PATH_1_0",
        "PYTHONHOME", "PYTHONPATH", "QT_PLUGIN_PATH", "PERLLIB",
    ] {
        command.env_remove(name);
    }
    let failed = |e: std::io::Error| format!("O Sigelo Presenter foi instalado, mas não abriu: {e}");
    let mut child = command.spawn().map_err(failed)?;
    // O `open` do macOS responde na hora se conseguiu.
    if cfg!(target_os = "macos") && !child.wait().map_err(failed)?.success() {
        return Err("O Sigelo Presenter foi instalado, mas não abriu. Procure por ele na pasta Aplicativos.".into());
    }
    Ok(())
}

/// Sem a janela preta do terminal no Windows.
fn quiet(program: &Path) -> Command {
    #[allow(unused_mut)]
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    command
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn so_oferece_quem_sabe_receber() {
        assert!(is_ready("0.10.1\n") && is_ready("0.11.0") && is_ready("1.0.0"));
        assert!(!is_ready("0.10.0") && !is_ready("0.9.37") && !is_ready("") && !is_ready("abc"));
    }

    #[test]
    fn recusa_manifesto_mexido() {
        let text = r#"{"manifest":"{\"version\":\"9.0.0\",\"files\":{}}","signature":"AAAA"}"#;
        assert!(read_manifest(text).err().unwrap().contains("não confere"));
        assert!(read_manifest("{}").is_err());
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn troca_o_arquivo_inteiro() {
        let dir = std::env::temp_dir().join(format!("sigelo-put-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let (file, place) = (dir.join("baixado"), dir.join("apps").join("Sigelo-Presenter.AppImage"));
        std::fs::write(&file, "novo").unwrap();
        put(&file, &place).unwrap();
        std::fs::write(&file, "mais novo").unwrap();
        put(&file, &place).unwrap();
        assert_eq!(std::fs::read_to_string(&place).unwrap(), "mais novo");
        assert_eq!(std::fs::read_dir(place.parent().unwrap()).unwrap().count(), 1);
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Com internet: `cargo test manifesto_publicado -- --ignored`
    #[test]
    #[ignore]
    fn manifesto_publicado() {
        let manifest = tauri::async_runtime::block_on(fetch()).unwrap();
        assert!(manifest.files.contains_key(platform()), "{}", manifest.version);
    }
}
