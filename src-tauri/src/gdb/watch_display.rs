/// Extract text content from GDB console stream lines (~"..." format).
pub fn extract_gdb_console_text(raw: &str) -> String {
    let mut result = String::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("~\"") {
            let inner = &trimmed[2..];
            let mut chars = inner.chars().peekable();
            let mut text = String::new();
            while let Some(c) = chars.next() {
                match c {
                    '"' => break,
                    '\\' => {
                        if let Some(next) = chars.next() {
                            match next {
                                'n' => text.push('\n'),
                                't' => text.push('\t'),
                                '"' => text.push('"'),
                                '\\' => text.push('\\'),
                                _ => {
                                    text.push('\\');
                                    text.push(next);
                                }
                            }
                        }
                    }
                    _ => text.push(c),
                }
            }
            result.push_str(&text);
        }
    }
    result
}

/// Parse display output lines like "1: uwTick = 12345"
pub fn parse_display_line(line: &str) -> Option<(u32, String, String)> {
    let trimmed = line.trim();
    let colon_pos = trimmed.find(':')?;
    let index: u32 = trimmed[..colon_pos].trim().parse().ok()?;
    let rest = trimmed[colon_pos + 1..].trim();
    let eq_pos = rest.find('=')?;
    let expr_part = rest[..eq_pos].trim().to_string();
    let value_part = rest[eq_pos + 1..].trim().to_string();
    Some((index, expr_part, value_part))
}
