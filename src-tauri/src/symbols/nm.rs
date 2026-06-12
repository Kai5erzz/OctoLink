pub fn resolve_nm_path(toolchain_bin_dir: Option<&str>) -> String {
    if let Some(dir) = toolchain_bin_dir {
        if !dir.trim().is_empty() {
            let nm_name = if cfg!(target_os = "windows") {
                "arm-none-eabi-nm.exe"
            } else {
                "arm-none-eabi-nm"
            };
            return std::path::Path::new(dir.trim())
                .join(nm_name)
                .to_string_lossy()
                .to_string();
        }
    }
    "arm-none-eabi-nm".to_string()
}

pub fn resolve_nm_exe_path(nm_path: Option<&str>, gdb_path: Option<&str>) -> String {
    if let Some(p) = nm_path {
        if !p.trim().is_empty() {
            return p.trim().to_string();
        }
    }
    if let Some(gdb) = gdb_path {
        let path = std::path::Path::new(gdb);
        if let Some(parent) = path.parent() {
            let nm_name = if cfg!(windows) {
                "arm-none-eabi-nm.exe"
            } else {
                "arm-none-eabi-nm"
            };
            return parent.join(nm_name).to_string_lossy().to_string();
        }
    }
    "arm-none-eabi-nm".to_string()
}
