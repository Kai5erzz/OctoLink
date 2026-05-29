pub fn classify_nm_type(t: &str) -> (&'static str, bool, bool) {
    match t {
        "B" | "b" | "S" | "s" => (".bss", false, true),
        "D" | "d" => (".data", false, true),
        "R" | "r" => (".rodata", false, true),
        "C" | "c" => (".common", false, true),
        "V" | "v" => (".bss", false, true),
        "T" | "t" => (".text", true, false),
        "W" | "w" => (".text", true, false),
        _ => ("unknown", false, false),
    }
}
