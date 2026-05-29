use crate::types::OpenOcdConfig;

pub fn openocd_port_error(port: u16) -> String {
    format!(
        "Port {} is already occupied. Another OpenOCD process may be running. \
         Run taskkill /F /IM openocd.exe or stop the existing process first.",
        port
    )
}

pub fn build_openocd_args(config: &OpenOcdConfig) -> Vec<String> {
    let mut args: Vec<String> = Vec::new();

    if let Some(ref scripts) = config.scripts_dir {
        if !scripts.trim().is_empty() {
            args.push("-s".into());
            args.push(scripts.trim().to_string());
        }
    }

    match config.mode.as_str() {
        "custom" => {
            if let Some(ref cfgs) = config.cfg_files {
                for cfg in cfgs {
                    let trimmed = cfg.trim();
                    if !trimmed.is_empty() {
                        args.push("-f".into());
                        args.push(trimmed.to_string());
                    }
                }
            }
            if let Some(ref cmds) = config.commands {
                for cmd in cmds {
                    let trimmed = cmd.trim();
                    if !trimmed.is_empty() {
                        args.push("-c".into());
                        args.push(trimmed.to_string());
                    }
                }
            }
        }
        _ => {
            if let Some(ref iface) = config.interface_cfg {
                if !iface.trim().is_empty() {
                    args.push("-f".into());
                    args.push(format!("interface/{}", iface.trim()));
                }
            }
            if let Some(ref target) = config.target_cfg {
                if !target.trim().is_empty() {
                    args.push("-f".into());
                    args.push(format!("target/{}", target.trim()));
                }
            }
            if let Some(speed) = config.adapter_speed {
                args.push("-c".into());
                args.push(format!("adapter speed {}", speed));
            }
        }
    }

    if config.disable_telnet_tcl {
        args.push("-c".into());
        args.push("tcl_port disabled; telnet_port disabled".into());
    }

    args
}

pub fn resolve_openocd_exe(config: &OpenOcdConfig) -> String {
    config
        .executable_path
        .as_ref()
        .filter(|p| !p.trim().is_empty())
        .map(|p| p.trim().to_string())
        .unwrap_or_else(|| "openocd".to_string())
}
