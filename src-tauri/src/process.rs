//! Cross-platform process launch helpers.
//!
//! Windows GUI applications do not have a console of their own.  Without an
//! explicit creation flag, each console executable we probe or run can briefly
//! create a visible console window.  Keep that policy in one place so that
//! service processes still retain their normal stdio pipes.

use std::ffi::OsStr;

/// Creates a standard child process command without showing a console window
/// on Windows.  On other platforms this is exactly `std::process::Command::new`.
pub fn no_window_command<S: AsRef<OsStr>>(program: S) -> std::process::Command {
    let mut command = std::process::Command::new(program);
    configure_no_window(&mut command);
    command
}

/// Applies the no-console policy to an already-built standard command.
pub fn configure_no_window(command: &mut std::process::Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;

        // CREATE_NO_WINDOW. This suppresses the transient console allocated
        // for console subsystem executables while preserving stdin/stdout/stderr.
        command.creation_flags(0x0800_0000);
    }

    #[cfg(not(windows))]
    {
        let _ = command;
    }
}

/// Applies the same policy to Tokio commands used by OctoLab's Python bridge.
pub fn configure_tokio_no_window(command: &mut tokio::process::Command) {
    configure_no_window(command.as_std_mut());
}
