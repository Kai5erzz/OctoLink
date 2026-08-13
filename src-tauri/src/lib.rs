pub mod commands;
pub mod debug_control;
pub mod debug_flow;
pub mod gdb;
pub mod mcp;
pub mod octolab;
pub mod openocd;
pub mod process;
pub mod serial;
pub mod session_control;
pub mod state;
pub mod symbols;
pub mod types;
pub mod utils;

use tauri::Manager;

pub fn default_true() -> bool {
    true
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(state::init_openocd_state())
        .manage(state::init_gdb_state())
        .manage(state::init_offline_symbol_indexer_state())
        .manage(state::init_serial_port_state())
        .manage(state::init_serial_experiment_state())
        .manage(state::init_virtual_mcu_state())
        .manage(state::init_debug_inspector_state())
        .manage(state::init_telemetry_history_state())
        .manage(session_control::DebugSessionControlState::default())
        .manage(debug_flow::DebugFlowState::default())
        .manage(commands::agent::AgentRequestRegistry::default())
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { .. } = event {
                    commands::window::close_octo_pet_if_open(window.app_handle());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::agent::agent_chat_completion,
            commands::agent::cancel_agent_request,
            commands::backend::get_backend_status,
            commands::toolchain::check_toolchain,
            commands::toolchain::check_workspace_health,
            commands::toolchain::kill_all_openocd_processes,
            commands::toolchain::kill_all_gdb_processes,
            commands::openocd::get_openocd_presets,
            commands::openocd::list_openocd_cfg_files,
            commands::openocd::start_openocd,
            commands::openocd::stop_openocd,
            commands::openocd::get_openocd_status,
            commands::openocd::flash_with_openocd,
            commands::gdb::start_gdb,
            commands::gdb::stop_gdb,
            commands::gdb::get_gdb_status,
            commands::gdb::send_gdb_mi_command,
            commands::gdb::query_gdb_mi_command,
            commands::gdb::connect_gdb_to_openocd,
            commands::gdb::evaluate_expression,
            commands::gdb::write_gdb_variable,
            commands::pid::pid_write_transaction,
            commands::octolab::octolab_engine_status,
            commands::octolab::octolab_run_demo,
            commands::octolab::octolab_run_serial_import,
            commands::octolab::octolab_list_runs,
            commands::gdb::batch_evaluate_expressions,
            commands::gdb::continue_target,
            commands::gdb::interrupt_target,
            commands::gdb::reset_halt_target,
            commands::gdb::reset_run_target,
            commands::watch::watch_poll,
            commands::memory::read_memory_u32,
            commands::memory::read_memory_bytes,
            commands::memory::monitor_mdw,
            commands::memory::resolve_watch_expression,
            commands::memory::openocd_sample_memory,
            commands::symbols::configure_gdb_display_watch,
            commands::symbols::poll_gdb_display,
            commands::symbols::read_text_file,
            commands::symbols::write_text_file,
            commands::symbols::get_file_fingerprint,
            commands::symbols::list_elf_symbols,
            commands::symbols::gdb_query_type,
            commands::symbols::gdb_list_global_variables,
            commands::symbols::gdb_expand_expression,
            commands::symbols::offline_gdb_list_variables,
            commands::symbols::offline_gdb_query_type,
            commands::symbols::offline_gdb_expand_expression,
            commands::symbols::offline_nm_list_variables,
            commands::offline_symbols::start_offline_symbol_indexer,
            commands::offline_symbols::stop_offline_symbol_indexer,
            commands::offline_symbols::get_offline_symbol_status,
            commands::offline_symbols::offline_list_global_variables,
            commands::offline_symbols::offline_query_type,
            commands::offline_symbols::offline_expand_expression,
            commands::serial::list_serial_ports,
            commands::serial::open_serial,
            commands::serial::close_serial,
            commands::serial::get_serial_status,
            commands::serial::write_serial,
            commands::serial::clear_serial_counters,
            commands::serial_experiment::serial_experiment_arm,
            commands::serial_experiment::serial_experiment_start,
            commands::serial_experiment::serial_experiment_abort,
            commands::serial_experiment::serial_experiment_finish,
            commands::serial_experiment::serial_experiment_status,
            commands::serial_experiment::serial_experiment_list,
            commands::virtual_mcu::virtual_mcu_start,
            commands::virtual_mcu::virtual_mcu_stop,
            commands::virtual_mcu::virtual_mcu_status,
            commands::virtual_mcu::virtual_mcu_generate_run_bundles,
            commands::telemetry::record_telemetry_samples,
            commands::telemetry::get_telemetry_history_snapshot,
            commands::session::set_active_workspace_config,
            commands::session::get_active_workspace_config,
            commands::session::set_telemetry_watch_set_receipt,
            commands::window::octolink_window_minimize,
            commands::window::octolink_window_toggle_maximize,
            commands::window::octolink_window_close,
            commands::window::window_minimize,
            commands::window::window_toggle_maximize,
            commands::window::window_close,
            commands::window::move_octo_pet_by_delta,
            commands::window::octopet_get_position,
            commands::window::octopet_set_position,
            commands::window::open_agent_debug_inspector,
            commands::window::open_pid_tuner_window,
            commands::window::open_octo_pet,
            commands::inspector::get_agent_debug_inspector_state,
            commands::inspector::clear_agent_debug_inspector_timeline,
            commands::inspector::get_agent_debug_source,
            commands::inspector::list_source_files,
            commands::inspector::inspector_set_breakpoint,
            commands::inspector::inspector_delete_breakpoint,
            commands::inspector::inspector_list_breakpoints,
            commands::inspector::inspector_step_into,
            commands::inspector::inspector_step_over,
            commands::inspector::inspector_step_out,
            commands::inspector::inspector_interrupt_target,
            commands::inspector::inspector_continue_target,
            mcp::start_mcp_server,
            mcp::stop_mcp_server,
            mcp::get_mcp_status,
            mcp::get_mcp_session_health_snapshot,
            mcp::get_mcp_permission_policy_snapshot,
            commands::setup::get_default_mcp_proxy_path,
            commands::setup::setup_claude_octolink_project
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
