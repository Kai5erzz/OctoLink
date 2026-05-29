/// Extract a quoted string field from a GDB/MI line.
/// e.g. extract_mi_string_field(r#"1001^done,value="123""#, "value") => Some("123")
pub fn extract_mi_string_field(line: &str, field: &str) -> Option<String> {
    let pattern = format!("{}=\"", field);
    let start = line.find(&pattern)? + pattern.len();
    let mut result = String::new();
    let mut chars = line[start..].chars();
    loop {
        match chars.next() {
            Some('"') => break,
            Some('\\') => {
                if let Some(c) = chars.next() {
                    match c {
                        'n' => result.push('\n'),
                        't' => result.push('\t'),
                        '"' => result.push('"'),
                        '\\' => result.push('\\'),
                        _ => {
                            result.push('\\');
                            result.push(c);
                        }
                    }
                }
            }
            Some(c) => result.push(c),
            None => return None,
        }
    }
    Some(result)
}

/// Parse a token-prefixed result line. Returns (token, result_class, full_line).
/// e.g. "1001^done,value=\"123\"" => Some((1001, "done", ...))
/// e.g. "1002^error,msg=\"...\"" => Some((1002, "error", ...))
pub fn parse_token_result(line: &str) -> Option<(u64, &str, &str)> {
    let caret_pos = line.find('^')?;
    let token_str = &line[..caret_pos];
    let token: u64 = token_str.parse().ok()?;
    let after_caret = &line[caret_pos + 1..];
    let result_class = match after_caret.find(',') {
        Some(pos) => &after_caret[..pos],
        None => after_caret,
    };
    Some((token, result_class, line))
}

/// Escape a string for GDB/MI protocol (inside double quotes).
pub fn escape_mi_string(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\t' => out.push_str("\\t"),
            _ => out.push(c),
        }
    }
    out
}
