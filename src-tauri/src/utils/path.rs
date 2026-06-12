pub fn basename_path(path: &str) -> String {
    path.replace('\\', "/")
        .split('/')
        .filter(|s| !s.is_empty())
        .last()
        .unwrap_or(path)
        .to_string()
}

pub fn is_c_keyword(s: &str) -> bool {
    matches!(
        s,
        "auto"
            | "break"
            | "case"
            | "char"
            | "const"
            | "continue"
            | "default"
            | "do"
            | "double"
            | "else"
            | "enum"
            | "extern"
            | "float"
            | "for"
            | "goto"
            | "if"
            | "int"
            | "long"
            | "register"
            | "return"
            | "short"
            | "signed"
            | "sizeof"
            | "static"
            | "struct"
            | "switch"
            | "typedef"
            | "union"
            | "unsigned"
            | "void"
            | "volatile"
            | "while"
            | "_Bool"
            | "_Complex"
            | "_Imaginary"
            | "inline"
            | "restrict"
    )
}

pub fn is_system_source_path(path: &str) -> bool {
    let p = path.replace('\\', "/").to_lowercase();
    p.contains("gnu-tools")
        || p.contains("newlib")
        || p.contains("arm-none-eabi")
        || p.contains("/libc/")
        || p.contains("\\libc\\")
        || p.contains("/gcc/")
}
