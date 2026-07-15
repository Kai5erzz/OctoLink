/// A parsed GDB/MI result record.
///
/// GDB/MI is a recursive grammar: a result field can contain a tuple or a list
/// of further result fields.  Keeping that structure is important for variable
/// objects, whose `children` field is nested several levels deep.
#[derive(Clone, Debug, PartialEq)]
pub struct MiResultRecord {
    pub token: Option<u64>,
    pub result_class: String,
    pub results: Vec<(String, MiValue)>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum MiValue {
    Const(String),
    Tuple(Vec<(String, MiValue)>),
    List(Vec<MiListItem>),
    Bare(String),
}

#[derive(Clone, Debug, PartialEq)]
pub enum MiListItem {
    Value(MiValue),
    Result(String, MiValue),
}

impl MiResultRecord {
    pub fn get(&self, key: &str) -> Option<&MiValue> {
        mi_result_get(&self.results, key)
    }
}

impl MiValue {
    pub fn as_str(&self) -> Option<&str> {
        match self {
            Self::Const(value) | Self::Bare(value) => Some(value),
            Self::Tuple(_) | Self::List(_) => None,
        }
    }

    pub fn as_results(&self) -> Option<&[(String, MiValue)]> {
        match self {
            Self::Tuple(results) => Some(results),
            Self::Const(_) | Self::List(_) | Self::Bare(_) => None,
        }
    }

    pub fn get(&self, key: &str) -> Option<&MiValue> {
        self.as_results()
            .and_then(|results| mi_result_get(results, key))
    }
}

pub fn mi_result_get<'a>(results: &'a [(String, MiValue)], key: &str) -> Option<&'a MiValue> {
    results
        .iter()
        .find(|(name, _)| name == key)
        .map(|(_, value)| value)
}

pub fn mi_result_find<'a>(results: &'a [(String, MiValue)], key: &str) -> Option<&'a MiValue> {
    for (name, value) in results {
        if name == key {
            return Some(value);
        }
        match value {
            MiValue::Tuple(nested) => {
                if let Some(found) = mi_result_find(nested, key) {
                    return Some(found);
                }
            }
            MiValue::List(items) => {
                for item in items {
                    let found = match item {
                        MiListItem::Value(MiValue::Tuple(nested))
                        | MiListItem::Result(_, MiValue::Tuple(nested)) => {
                            mi_result_find(nested, key)
                        }
                        MiListItem::Result(name, value) if name == key => Some(value),
                        _ => None,
                    };
                    if found.is_some() {
                        return found;
                    }
                }
            }
            MiValue::Const(_) | MiValue::Bare(_) => {}
        }
    }
    None
}

/// Parse the token result record from a complete GDB response.
///
/// Command helpers collect console/stream records before the final `^done` or
/// `^error` record, so this function intentionally searches all response lines.
pub fn parse_mi_result_record(raw: &str) -> Result<MiResultRecord, String> {
    let line = raw
        .lines()
        .find(|line| {
            let trimmed = line.trim();
            let caret = trimmed.find('^');
            caret
                .map(|index| {
                    (index == 0 || trimmed[..index].chars().all(|ch| ch.is_ascii_digit()))
                        && trimmed[index + 1..]
                            .chars()
                            .next()
                            .map(|ch| ch.is_ascii_alphabetic())
                            .unwrap_or(false)
                })
                .unwrap_or(false)
        })
        .ok_or_else(|| "GDB/MI response did not contain a result record".to_string())?;
    parse_mi_result_record_line(line.trim())
}

pub fn parse_mi_result_record_line(line: &str) -> Result<MiResultRecord, String> {
    let mut parser = MiParser::new(line);
    let token = parser.parse_token()?;
    parser.expect('^')?;
    let result_class = parser.parse_identifier()?;
    let mut results = Vec::new();
    while parser.consume(',') {
        results.push(parser.parse_result()?);
    }
    parser.skip_ws();
    if !parser.is_eof() {
        return Err(format!(
            "Unexpected trailing GDB/MI data at byte {}",
            parser.position
        ));
    }
    Ok(MiResultRecord {
        token,
        result_class,
        results,
    })
}

struct MiParser<'a> {
    input: &'a str,
    position: usize,
}

impl<'a> MiParser<'a> {
    fn new(input: &'a str) -> Self {
        Self { input, position: 0 }
    }

    fn is_eof(&self) -> bool {
        self.position >= self.input.len()
    }

    fn peek(&self) -> Option<char> {
        self.input[self.position..].chars().next()
    }

    fn next(&mut self) -> Option<char> {
        let ch = self.peek()?;
        self.position += ch.len_utf8();
        Some(ch)
    }

    fn skip_ws(&mut self) {
        while self
            .peek()
            .map(|ch| ch.is_ascii_whitespace())
            .unwrap_or(false)
        {
            self.next();
        }
    }

    fn consume(&mut self, expected: char) -> bool {
        self.skip_ws();
        if self.peek() == Some(expected) {
            self.next();
            true
        } else {
            false
        }
    }

    fn expect(&mut self, expected: char) -> Result<(), String> {
        if self.consume(expected) {
            Ok(())
        } else {
            Err(format!(
                "Expected '{}' in GDB/MI record at byte {}",
                expected, self.position
            ))
        }
    }

    fn parse_token(&mut self) -> Result<Option<u64>, String> {
        self.skip_ws();
        let start = self.position;
        while self.peek().map(|ch| ch.is_ascii_digit()).unwrap_or(false) {
            self.next();
        }
        if self.position == start {
            return Ok(None);
        }
        self.input[start..self.position]
            .parse::<u64>()
            .map(Some)
            .map_err(|error| format!("Invalid GDB/MI token: {}", error))
    }

    fn parse_identifier(&mut self) -> Result<String, String> {
        self.skip_ws();
        let start = self.position;
        while self
            .peek()
            .map(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-')
            .unwrap_or(false)
        {
            self.next();
        }
        if start == self.position {
            return Err(format!(
                "Expected identifier in GDB/MI record at byte {}",
                self.position
            ));
        }
        Ok(self.input[start..self.position].to_string())
    }

    fn parse_result(&mut self) -> Result<(String, MiValue), String> {
        let name = self.parse_identifier()?;
        self.expect('=')?;
        let value = self.parse_value()?;
        Ok((name, value))
    }

    fn parse_value(&mut self) -> Result<MiValue, String> {
        self.skip_ws();
        match self.peek() {
            Some('"') => self.parse_const().map(MiValue::Const),
            Some('{') => self.parse_tuple(),
            Some('[') => self.parse_list(),
            Some(_) => self.parse_bare().map(MiValue::Bare),
            None => Err("Unexpected end of GDB/MI value".to_string()),
        }
    }

    fn parse_const(&mut self) -> Result<String, String> {
        self.expect('"')?;
        let mut out = String::new();
        loop {
            let ch = self
                .next()
                .ok_or_else(|| "Unterminated GDB/MI string".to_string())?;
            match ch {
                '"' => return Ok(out),
                '\\' => out.push(self.parse_escape()?),
                value => out.push(value),
            }
        }
    }

    fn parse_escape(&mut self) -> Result<char, String> {
        let escaped = self
            .next()
            .ok_or_else(|| "Unterminated GDB/MI escape sequence".to_string())?;
        match escaped {
            'a' => Ok('\u{0007}'),
            'b' => Ok('\u{0008}'),
            'f' => Ok('\u{000C}'),
            'n' => Ok('\n'),
            'r' => Ok('\r'),
            't' => Ok('\t'),
            'v' => Ok('\u{000B}'),
            '"' => Ok('"'),
            '\\' => Ok('\\'),
            'x' => self.parse_radix_escape(16, 1, 2),
            digit @ '0'..='7' => self.parse_octal_escape(digit),
            other => Ok(other),
        }
    }

    fn parse_radix_escape(
        &mut self,
        radix: u32,
        min_digits: usize,
        max_digits: usize,
    ) -> Result<char, String> {
        let start = self.position;
        let mut count = 0usize;
        while count < max_digits && self.peek().and_then(|ch| ch.to_digit(radix)).is_some() {
            self.next();
            count += 1;
        }
        if count < min_digits {
            return Err(format!("Invalid GDB/MI escape sequence at byte {}", start));
        }
        let value = u32::from_str_radix(&self.input[start..self.position], radix)
            .map_err(|error| format!("Invalid GDB/MI escape value: {}", error))?;
        char::from_u32(value).ok_or_else(|| "Invalid GDB/MI escape character".to_string())
    }

    fn parse_octal_escape(&mut self, first: char) -> Result<char, String> {
        let mut value = first
            .to_digit(8)
            .ok_or_else(|| "Invalid octal GDB/MI escape".to_string())?;
        for _ in 0..2 {
            let Some(next) = self.peek().and_then(|ch| ch.to_digit(8)) else {
                break;
            };
            self.next();
            value = value * 8 + next;
        }
        char::from_u32(value).ok_or_else(|| "Invalid octal GDB/MI escape character".to_string())
    }

    fn parse_tuple(&mut self) -> Result<MiValue, String> {
        self.expect('{')?;
        let mut results = Vec::new();
        if self.consume('}') {
            return Ok(MiValue::Tuple(results));
        }
        loop {
            results.push(self.parse_result()?);
            if self.consume('}') {
                return Ok(MiValue::Tuple(results));
            }
            self.expect(',')?;
        }
    }

    fn parse_list(&mut self) -> Result<MiValue, String> {
        self.expect('[')?;
        let mut items = Vec::new();
        if self.consume(']') {
            return Ok(MiValue::List(items));
        }
        loop {
            self.skip_ws();
            let checkpoint = self.position;
            let parsed_item = if self.looks_like_result() {
                let (name, value) = self.parse_result()?;
                MiListItem::Result(name, value)
            } else {
                self.position = checkpoint;
                MiListItem::Value(self.parse_value()?)
            };
            items.push(parsed_item);
            if self.consume(']') {
                return Ok(MiValue::List(items));
            }
            self.expect(',')?;
        }
    }

    fn looks_like_result(&self) -> bool {
        let mut cursor = self.position;
        let bytes = self.input.as_bytes();
        while cursor < bytes.len() && bytes[cursor].is_ascii_whitespace() {
            cursor += 1;
        }
        let start = cursor;
        while cursor < bytes.len()
            && (bytes[cursor].is_ascii_alphanumeric()
                || bytes[cursor] == b'_'
                || bytes[cursor] == b'-')
        {
            cursor += 1;
        }
        cursor > start && cursor < bytes.len() && bytes[cursor] == b'='
    }

    fn parse_bare(&mut self) -> Result<String, String> {
        self.skip_ws();
        let start = self.position;
        while self
            .peek()
            .map(|ch| ch != ',' && ch != ']' && ch != '}' && !ch.is_ascii_whitespace())
            .unwrap_or(false)
        {
            self.next();
        }
        if start == self.position {
            return Err(format!("Expected GDB/MI value at byte {}", self.position));
        }
        Ok(self.input[start..self.position].to_string())
    }
}

/// Extract a quoted string field from a GDB/MI line.
/// e.g. extract_mi_string_field(r#"1001^done,value=\"123\""#, "value") => Some("123")
pub fn extract_mi_string_field(line: &str, field: &str) -> Option<String> {
    parse_mi_result_record(line).ok().and_then(|record| {
        mi_result_find(&record.results, field)
            .and_then(MiValue::as_str)
            .map(ToString::to_string)
    })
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_nested_var_object_children() {
        let raw = r#"~"console\n"
1002^done,numchild="2",children=[child={name="var1.a",exp="a",numchild="0",type="int",value="1"},child={name="var1.items",exp="items",numchild="4",type="float [4]",dynamic="0"}],has_more="0""#;
        let record = parse_mi_result_record(raw).expect("valid MI result");
        assert_eq!(record.token, Some(1002));
        assert_eq!(record.result_class, "done");
        let children = record.get("children").expect("children");
        let MiValue::List(items) = children else {
            panic!("children must be a list");
        };
        assert_eq!(items.len(), 2);
        let MiListItem::Result(name, MiValue::Tuple(first)) = &items[0] else {
            panic!("first child must be a result tuple");
        };
        assert_eq!(name, "child");
        assert_eq!(
            mi_result_get(first, "exp").and_then(MiValue::as_str),
            Some("a")
        );
        assert_eq!(
            mi_result_get(first, "type").and_then(MiValue::as_str),
            Some("int")
        );
    }

    #[test]
    fn supports_escaped_strings_and_error_records() {
        let record = parse_mi_result_record(r#"1003^error,msg="cannot read \"foo\"\nnext""#)
            .expect("valid MI error");
        assert_eq!(record.result_class, "error");
        assert_eq!(
            record.get("msg").and_then(MiValue::as_str),
            Some("cannot read \"foo\"\nnext")
        );
        assert_eq!(
            extract_mi_string_field(r#"1003^error,msg="cannot read \"foo\"\nnext""#, "msg"),
            Some("cannot read \"foo\"\nnext".to_string())
        );
    }

    #[test]
    fn parses_lists_of_plain_values() {
        let record = parse_mi_result_record(
            r#"1^done,thread-ids={thread-id="1",thread-id="2"},ids=["a","b"]"#,
        )
        .expect("valid MI result");
        let MiValue::List(values) = record.get("ids").expect("ids") else {
            panic!("ids must be a list");
        };
        assert_eq!(values.len(), 2);
    }
}
