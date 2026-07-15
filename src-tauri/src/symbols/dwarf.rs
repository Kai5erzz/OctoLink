use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::hash::Hash;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

use gimli::{
    constants, AttributeValue, DebuggingInformationEntry, Dwarf, DwarfSections, EndianSlice,
    Operation, Reader, RunTimeEndian, SectionId, Unit, UnitOffset,
};
use object::{Object, ObjectSection};

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DwarfVariable {
    pub name: String,
    pub expression: String,
    pub source_path: Option<String>,
    pub type_name: Option<String>,
    pub is_static: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct DwarfVariableIndex {
    pub variables: Vec<DwarfVariable>,
    pub unit_count: usize,
    pub skipped_units: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct DwarfCacheKey {
    elf_path: PathBuf,
    file_len: u64,
    modified: Option<SystemTime>,
    include_static: bool,
    include_system_files: bool,
    max_variables: usize,
}

#[derive(Clone, Debug)]
struct CachedDwarfIndex {
    key: DwarfCacheKey,
    index: DwarfVariableIndex,
}

const DWARF_CACHE_CAPACITY: usize = 4;
static DWARF_INDEX_CACHE: OnceLock<Mutex<Vec<CachedDwarfIndex>>> = OnceLock::new();

#[derive(Clone, Debug)]
struct ScopeFrame {
    tag: gimli::DwTag,
    qualifier: Option<String>,
}

pub fn index_dwarf_variables(
    elf_path: &str,
    include_static: bool,
    include_system_files: bool,
    max_variables: usize,
) -> Result<DwarfVariableIndex, String> {
    let max_variables = max_variables.clamp(1, 100_000);
    let metadata = std::fs::metadata(elf_path)
        .map_err(|error| format!("Failed to read ELF metadata: {}", error))?;
    let key = DwarfCacheKey {
        elf_path: std::fs::canonicalize(elf_path).unwrap_or_else(|_| PathBuf::from(elf_path)),
        file_len: metadata.len(),
        modified: metadata.modified().ok(),
        include_static,
        include_system_files,
        max_variables,
    };
    let cache = DWARF_INDEX_CACHE.get_or_init(|| Mutex::new(Vec::new()));
    if let Some(index) = cache
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .iter()
        .find(|entry| entry.key == key)
        .map(|entry| entry.index.clone())
    {
        return Ok(index);
    }

    let data = std::fs::read(elf_path)
        .map_err(|error| format!("Failed to read ELF for DWARF indexing: {}", error))?;
    let object = object::File::parse(&*data)
        .map_err(|error| format!("Failed to parse ELF object: {}", error))?;
    let endian = if object.is_little_endian() {
        RunTimeEndian::Little
    } else {
        RunTimeEndian::Big
    };

    let sections = DwarfSections::load(|id: SectionId| -> Result<Vec<u8>, String> {
        let bytes = object
            .section_by_name(id.name())
            .map(|section| {
                section
                    .uncompressed_data()
                    .map(Cow::into_owned)
                    .map_err(|error| {
                        format!(
                            "Failed to decompress DWARF section {}: {}",
                            id.name(),
                            error
                        )
                    })
            })
            .transpose()?
            .unwrap_or_default();
        Ok(bytes)
    })?;
    let dwarf = sections.borrow(|section| EndianSlice::new(section, endian));
    let index =
        collect_dwarf_variables(&dwarf, include_static, include_system_files, max_variables)?;
    let mut cache = cache.lock().unwrap_or_else(|error| error.into_inner());
    cache.retain(|entry| entry.key != key);
    cache.push(CachedDwarfIndex {
        key,
        index: index.clone(),
    });
    if cache.len() > DWARF_CACHE_CAPACITY {
        let remove_count = cache.len() - DWARF_CACHE_CAPACITY;
        cache.drain(0..remove_count);
    }
    Ok(index)
}

fn collect_dwarf_variables<R: Reader>(
    dwarf: &Dwarf<R>,
    include_static: bool,
    include_system_files: bool,
    max_variables: usize,
) -> Result<DwarfVariableIndex, String> {
    let max_variables = max_variables.clamp(1, 100_000);
    let mut index = DwarfVariableIndex::default();
    let mut seen = HashSet::new();
    let mut units = dwarf.units();

    while let Some(header) = units
        .next()
        .map_err(|error| format!("Failed to read DWARF unit header: {}", error))?
    {
        let unit = match dwarf.unit(header) {
            Ok(unit) => unit,
            Err(_) => {
                index.skipped_units += 1;
                continue;
            }
        };
        index.unit_count += 1;
        let source_path = unit_source_path(&unit);
        if !include_system_files
            && source_path
                .as_deref()
                .map(crate::utils::path::is_system_source_path)
                .unwrap_or(false)
        {
            continue;
        }

        let scope_qualifiers = match collect_scope_qualifiers(dwarf, &unit) {
            Ok(qualifiers) => qualifiers,
            Err(_) => {
                index.skipped_units += 1;
                continue;
            }
        };

        let mut entries = unit.entries();
        let mut scopes: Vec<ScopeFrame> = Vec::new();
        let mut depth = 0isize;
        loop {
            let next = match entries.next_dfs() {
                Ok(next) => next,
                Err(_) => {
                    index.skipped_units += 1;
                    break;
                }
            };
            let Some((delta_depth, entry)) = next else {
                break;
            };
            depth += delta_depth;
            if depth < 0 {
                depth = 0;
            }
            scopes.truncate(depth as usize);

            if entry.tag() == constants::DW_TAG_variable {
                if let Some(variable) = dwarf_variable_from_entry(
                    dwarf,
                    &unit,
                    entry,
                    &scopes,
                    source_path.clone(),
                    include_static,
                    &scope_qualifiers,
                ) {
                    let key = format!(
                        "{}\u{0}{}",
                        variable.source_path.as_deref().unwrap_or(""),
                        variable.expression
                    );
                    if seen.insert(key) {
                        index.variables.push(variable);
                        if index.variables.len() >= max_variables {
                            return Ok(index);
                        }
                    }
                }
            }

            scopes.push(ScopeFrame {
                tag: entry.tag(),
                qualifier: scope_qualifier(dwarf, &unit, entry),
            });
        }
    }

    Ok(index)
}

fn collect_scope_qualifiers<R: Reader>(
    dwarf: &Dwarf<R>,
    unit: &Unit<R>,
) -> Result<HashMap<UnitOffset<R::Offset>, Vec<String>>, String>
where
    R::Offset: Eq + Hash,
{
    let mut result = HashMap::new();
    let mut entries = unit.entries();
    let mut scopes: Vec<ScopeFrame> = Vec::new();
    let mut depth = 0isize;

    while let Some((delta_depth, entry)) = entries
        .next_dfs()
        .map_err(|error| format!("Failed to index DWARF scopes: {}", error))?
    {
        depth = (depth + delta_depth).max(0);
        scopes.truncate(depth as usize);
        if entry.tag() == constants::DW_TAG_variable {
            result.insert(
                entry.offset(),
                scopes
                    .iter()
                    .filter(|scope| is_qualifying_scope(scope.tag))
                    .filter_map(|scope| scope.qualifier.clone())
                    .collect(),
            );
        }
        scopes.push(ScopeFrame {
            tag: entry.tag(),
            qualifier: scope_qualifier(dwarf, unit, entry),
        });
    }

    Ok(result)
}

fn dwarf_variable_from_entry<R: Reader>(
    dwarf: &Dwarf<R>,
    unit: &Unit<R>,
    entry: &DebuggingInformationEntry<'_, '_, R>,
    scopes: &[ScopeFrame],
    source_path: Option<String>,
    include_static: bool,
    scope_qualifiers: &HashMap<UnitOffset<R::Offset>, Vec<String>>,
) -> Option<DwarfVariable> {
    if direct_flag(entry, constants::DW_AT_declaration).unwrap_or(false)
        || resolved_flag(unit, entry, constants::DW_AT_artificial).unwrap_or(false)
    {
        return None;
    }

    let name = resolved_string(dwarf, unit, entry, constants::DW_AT_name)?;
    if !is_source_identifier(&name) {
        return None;
    }

    let external = resolved_flag(unit, entry, constants::DW_AT_external).unwrap_or(false);
    let in_function = scopes.iter().any(|scope| {
        matches!(
            scope.tag,
            constants::DW_TAG_subprogram
                | constants::DW_TAG_inlined_subroutine
                | constants::DW_TAG_lexical_block
        )
    });
    let fixed_storage = has_fixed_storage_location(unit, entry);

    // Automatic locals are deliberately excluded. Function-local statics have
    // a DW_OP_addr/DW_OP_addrx location and are retained.
    if in_function && !fixed_storage && !external {
        return None;
    }
    let is_static = !external;
    if is_static && !include_static {
        return None;
    }

    let current_qualifiers: Vec<String> = scopes
        .iter()
        .filter(|scope| is_qualifying_scope(scope.tag))
        .filter_map(|scope| scope.qualifier.clone())
        .collect();
    let mut qualifiers = referenced_scope_qualifiers(unit, entry, scope_qualifiers, 0)
        .filter(|qualifiers| !qualifiers.is_empty())
        .unwrap_or(current_qualifiers);
    qualifiers.push(name);
    let expression = qualifiers.join("::");

    Some(DwarfVariable {
        name: expression.clone(),
        expression,
        source_path,
        type_name: resolved_type_name(dwarf, unit, entry, 0),
        is_static,
    })
}

fn is_qualifying_scope(tag: gimli::DwTag) -> bool {
    matches!(
        tag,
        constants::DW_TAG_namespace
            | constants::DW_TAG_class_type
            | constants::DW_TAG_structure_type
            | constants::DW_TAG_union_type
    )
}

fn referenced_scope_qualifiers<R: Reader>(
    unit: &Unit<R>,
    entry: &DebuggingInformationEntry<'_, '_, R>,
    scope_qualifiers: &HashMap<UnitOffset<R::Offset>, Vec<String>>,
    depth: usize,
) -> Option<Vec<String>> {
    if depth > 8 {
        return None;
    }
    for attribute in [
        constants::DW_AT_specification,
        constants::DW_AT_abstract_origin,
    ] {
        let Ok(Some(AttributeValue::UnitRef(offset))) = entry.attr_value(attribute) else {
            continue;
        };
        if let Some(qualifiers) = scope_qualifiers.get(&offset) {
            if !qualifiers.is_empty() {
                return Some(qualifiers.clone());
            }
        }
        let Ok(referenced) = unit.entry(offset) else {
            continue;
        };
        if let Some(qualifiers) =
            referenced_scope_qualifiers(unit, &referenced, scope_qualifiers, depth + 1)
        {
            return Some(qualifiers);
        }
    }
    None
}

fn scope_qualifier<R: Reader>(
    dwarf: &Dwarf<R>,
    unit: &Unit<R>,
    entry: &DebuggingInformationEntry<'_, '_, R>,
) -> Option<String> {
    if !matches!(
        entry.tag(),
        constants::DW_TAG_namespace
            | constants::DW_TAG_class_type
            | constants::DW_TAG_structure_type
            | constants::DW_TAG_union_type
    ) {
        return None;
    }
    resolved_string(dwarf, unit, entry, constants::DW_AT_name)
}

fn resolved_attribute<R: Reader>(
    unit: &Unit<R>,
    entry: &DebuggingInformationEntry<'_, '_, R>,
    attribute: gimli::DwAt,
    depth: usize,
) -> Option<AttributeValue<R>> {
    if depth > 8 {
        return None;
    }
    if let Ok(Some(value)) = entry.attr_value(attribute) {
        return Some(value);
    }
    for reference_attribute in [
        constants::DW_AT_specification,
        constants::DW_AT_abstract_origin,
    ] {
        let Ok(Some(AttributeValue::UnitRef(offset))) = entry.attr_value(reference_attribute)
        else {
            continue;
        };
        let Ok(referenced) = unit.entry(offset) else {
            continue;
        };
        if let Some(value) = resolved_attribute(unit, &referenced, attribute, depth + 1) {
            return Some(value);
        }
    }
    None
}

fn resolved_string<R: Reader>(
    dwarf: &Dwarf<R>,
    unit: &Unit<R>,
    entry: &DebuggingInformationEntry<'_, '_, R>,
    attribute: gimli::DwAt,
) -> Option<String> {
    let value = resolved_attribute(unit, entry, attribute, 0)?;
    dwarf
        .attr_string(unit, value)
        .ok()?
        .to_string_lossy()
        .ok()
        .map(Cow::into_owned)
}

fn resolved_flag<R: Reader>(
    unit: &Unit<R>,
    entry: &DebuggingInformationEntry<'_, '_, R>,
    attribute: gimli::DwAt,
) -> Option<bool> {
    match resolved_attribute(unit, entry, attribute, 0)? {
        AttributeValue::Flag(value) => Some(value),
        AttributeValue::Data1(value) => Some(value != 0),
        AttributeValue::Udata(value) => Some(value != 0),
        _ => None,
    }
}

fn direct_flag<R: Reader>(
    entry: &DebuggingInformationEntry<'_, '_, R>,
    attribute: gimli::DwAt,
) -> Option<bool> {
    match entry.attr_value(attribute).ok()?? {
        AttributeValue::Flag(value) => Some(value),
        AttributeValue::Data1(value) => Some(value != 0),
        AttributeValue::Udata(value) => Some(value != 0),
        _ => None,
    }
}

fn has_fixed_storage_location<R: Reader>(
    unit: &Unit<R>,
    entry: &DebuggingInformationEntry<'_, '_, R>,
) -> bool {
    let Some(value) = resolved_attribute(unit, entry, constants::DW_AT_location, 0) else {
        return false;
    };
    match value {
        AttributeValue::Exprloc(expression) => {
            let mut operations = expression.operations(unit.encoding());
            matches!(
                operations.next(),
                Ok(Some(
                    Operation::Address { .. } | Operation::AddressIndex { .. }
                ))
            )
        }
        // Location lists are also used for optimized automatic locals. Without
        // evaluating their ranges, treating them as fixed storage introduces
        // false global candidates, so only explicit addresses are accepted.
        _ => false,
    }
}

fn resolved_type_name<R: Reader>(
    dwarf: &Dwarf<R>,
    unit: &Unit<R>,
    entry: &DebuggingInformationEntry<'_, '_, R>,
    depth: usize,
) -> Option<String> {
    if depth > 12 {
        return None;
    }
    let type_offset = match resolved_attribute(unit, entry, constants::DW_AT_type, 0)? {
        AttributeValue::UnitRef(offset) => offset,
        _ => return None,
    };
    let type_entry = unit.entry(type_offset).ok()?;
    if let Some(name) = resolved_string(dwarf, unit, &type_entry, constants::DW_AT_name) {
        return match type_entry.tag() {
            constants::DW_TAG_structure_type => Some(format!("struct {}", name)),
            constants::DW_TAG_union_type => Some(format!("union {}", name)),
            constants::DW_TAG_class_type => Some(format!("class {}", name)),
            constants::DW_TAG_enumeration_type => Some(format!("enum {}", name)),
            _ => Some(name),
        };
    }

    let nested = resolved_type_name(dwarf, unit, &type_entry, depth + 1);
    match type_entry.tag() {
        constants::DW_TAG_pointer_type => Some(format!(
            "{} *",
            nested.unwrap_or_else(|| "void".to_string())
        )),
        constants::DW_TAG_reference_type => nested.map(|name| format!("{} &", name)),
        constants::DW_TAG_rvalue_reference_type => nested.map(|name| format!("{} &&", name)),
        constants::DW_TAG_const_type => nested.map(|name| format!("const {}", name)),
        constants::DW_TAG_volatile_type => nested.map(|name| format!("volatile {}", name)),
        constants::DW_TAG_array_type => Some(format!(
            "{} []",
            nested.unwrap_or_else(|| "unknown".to_string())
        )),
        constants::DW_TAG_structure_type => Some("struct".to_string()),
        constants::DW_TAG_union_type => Some("union".to_string()),
        constants::DW_TAG_class_type => Some("class".to_string()),
        constants::DW_TAG_enumeration_type => Some("enum".to_string()),
        _ => nested,
    }
}

fn unit_source_path<R: Reader>(unit: &Unit<R>) -> Option<String> {
    let name = unit.name.as_ref()?.to_string_lossy().ok()?.into_owned();
    if name.trim().is_empty() {
        return None;
    }
    let path = Path::new(&name);
    if path.is_absolute() {
        return Some(normalize_path(path));
    }
    let comp_dir = unit
        .comp_dir
        .as_ref()
        .and_then(|reader| reader.to_string_lossy().ok())
        .map(Cow::into_owned);
    let joined = comp_dir
        .filter(|directory| !directory.trim().is_empty())
        .map(PathBuf::from)
        .map(|directory| directory.join(path))
        .unwrap_or_else(|| path.to_path_buf());
    Some(normalize_path(&joined))
}

fn normalize_path(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

fn is_source_identifier(name: &str) -> bool {
    let mut chars = name.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    (first == '_' || first.is_alphabetic()) && chars.all(|ch| ch == '_' || ch.is_alphanumeric())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_identifier_accepts_unicode_and_rejects_linker_names() {
        assert!(is_source_identifier("control_state"));
        assert!(is_source_identifier("速度环"));
        assert!(!is_source_identifier("$d"));
        assert!(!is_source_identifier("foo.bar"));
        assert!(!is_source_identifier("1value"));
    }

    #[test]
    fn normalizes_windows_paths_for_stable_deduplication() {
        assert_eq!(
            normalize_path(Path::new(r"C:\project\src\main.c")),
            "C:/project/src/main.c"
        );
    }

    #[test]
    #[ignore = "set OCTOLINK_DWARF_FIXTURE to a compiler-generated ELF"]
    fn indexes_compiler_generated_elf_fixture() {
        let elf = std::env::var("OCTOLINK_DWARF_FIXTURE")
            .expect("OCTOLINK_DWARF_FIXTURE must point to an ELF");
        let index = index_dwarf_variables(&elf, true, false, 10_000)
            .expect("fixture DWARF should be readable");
        assert_eq!(
            index,
            index_dwarf_variables(&elf, true, false, 10_000)
                .expect("cached fixture DWARF should be readable")
        );
        let expressions: HashSet<_> = index
            .variables
            .iter()
            .map(|variable| variable.expression.as_str())
            .collect();
        assert!(expressions.contains("controller::state"));
        assert!(expressions.contains("controller::gains"));
        assert!(expressions.contains("function_counter"));
        assert!(index
            .variables
            .iter()
            .find(|variable| variable.expression == "controller::state")
            .and_then(|variable| variable.type_name.as_deref())
            .is_some());
    }
}
